import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const page = name => readFileSync(new URL("../src/pages/" + name + ".tsx", import.meta.url), "utf8");
test("patient and caregiver profiles open directly; list edit and actions are removed", () => {
  for (const name of ["PatientRecordsPage", "StaffRecordsPage"]) {
    const source = page(name);
    assert.match(source, /<DirectoryNameLink name=\{row.name\} onOpen=/);
    assert.doesNotMatch(source, /DirectoryActions|openEdit|editOpen|updateMutation/);
    assert.match(source, /colSpan=\{5\}/);
    assert.match(source, /<DirectoryMobileHeader[^>]+onOpen=/);
  }
});
test("care manager name opens details while account actions remain", () => {
  const source = page("CareManagersPage");
  assert.match(source, /<DirectoryNameLink name=\{managerName\(manager\)\} onOpen=/);
  assert.doesNotMatch(source, /label: "View details"/);
  assert.match(source, /Provide account/);
  assert.match(source, /Reset password/);
});
test("attendance retains per-duty navigation without an action column", () => {
  const source = page("AttendanceSchedulesPage");
  assert.match(source, /<DirectoryNameLink name=\{schedule.patient.name/);
  assert.match(source, /group.duties.length > 1 && <DirectoryNameLink/);
  assert.doesNotMatch(source, /DirectoryActions|<TableCell>Actions<\/TableCell>/);
  assert.match(source, /colSpan=\{6\}/);
});
test("scheduled calls keep sortable headers and only conditional retry actions", () => {
  const source = page("ScheduledCallsPage");
  assert.match(source, /<DirectoryNameLink name=\{row.schedule.patient.name/);
  assert.match(source, /const retryAction = \(row: Row\) => retryAvailable\(row\)/);
  assert.match(source, /<TableCell>\{retryAction\(row\)\}<\/TableCell>/);
  assert.match(source, /actions=\{retryAction\(row\)\}/);
  assert.match(source, /<TableSortLabel/);
  assert.doesNotMatch(source, /DirectoryActions|actionMenu/);
});
