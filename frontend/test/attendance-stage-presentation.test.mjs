import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
const code = ts.transpileModule(readFileSync(new URL("../src/utils/attendanceStagePresentation.ts", import.meta.url), "utf8"), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
const { isAttendanceUnreachable, attendanceStageReviewChip, actualAttendanceLabel, closedAttendanceStageStatus, chiefVoiceDisplayText } = await import("data:text/javascript;base64," + Buffer.from(code).toString("base64"));
test("exhausted care manager retries have a distinct unreachable chip", () => {
  assert.equal(isAttendanceUnreachable("unresolved", "care_manager_retry_limit_reached"), true);
  assert.deepEqual(attendanceStageReviewChip("unresolved", "care_manager_retry_limit_reached"), { status: "unreachable", labelOverride: "Unreachable" });
});
test("missing phone, blocked calls and unknown unresolved reasons are not unreachable", () => {
  for (const reason of ["care_manager_phone_unavailable", "dev_recipient_not_allowlisted", null]) {
    assert.equal(isAttendanceUnreachable("unresolved", reason), false);
    assert.equal(attendanceStageReviewChip("unresolved", reason).labelOverride, "Review");
  }
});
test("unclear responses and active escalations retain their existing labels", () => {
  assert.equal(attendanceStageReviewChip("review", "care_manager_response_unconfirmed").labelOverride, "Review");
  assert.equal(attendanceStageReviewChip("escalated", "care_manager_retry_limit_reached").labelOverride, "Escalation");
  assert.equal(isAttendanceUnreachable("not_answered", "consecutive_no_answer_limit_reached"), false);
});

test("same displayed attendance minute is omitted, including seconds and offset differences", () => {
  const scheduled = new Date("2026-12-06T08:00:00+05:30");
  assert.equal(actualAttendanceLabel(scheduled, "2026-12-06T08:00:00+05:30"), null);
  assert.equal(actualAttendanceLabel(scheduled, "2026-12-06T02:30:59.999Z"), null);
  assert.equal(actualAttendanceLabel(scheduled, null), null);
});
test("earlier and later actual attendance show time only on the same IST day", () => {
  const scheduled = new Date("2026-12-06T08:00:00+05:30");
  const normalize = text => text.replace(/\s+/g, " ").toUpperCase();
  assert.equal(normalize(actualAttendanceLabel(scheduled, "2026-12-06T07:00:00+05:30")), "7:00 AM");
  assert.equal(normalize(actualAttendanceLabel(scheduled, "2026-12-06T08:15:00+05:30")), "8:15 AM");
  assert.equal(normalize(actualAttendanceLabel(new Date("2026-12-06T18:00:00+05:30"), "2026-12-06T19:00:00+05:30")), "7:00 PM");
});
test("overnight attendance compares full IST dates rather than only clock time", () => {
  const label = actualAttendanceLabel(new Date("2026-12-06T23:30:00+05:30"), "2026-12-06T18:45:00Z");
  assert.match(label, /7 Dec 2026/);
  assert.match(label, /12:15\s*am/i);
  assert.match(actualAttendanceLabel(new Date("2026-12-06T08:00:00+05:30"), "2026-12-07T08:00:00+05:30"), /7 Dec 2026/);
});
test("unknown scheduled time cannot hide the actual date and time", () => {
  assert.match(actualAttendanceLabel(null, "2026-12-06T08:00:00+05:30"), /6 Dec 2026/);
  assert.match(actualAttendanceLabel(new Date("invalid"), "2026-12-06T08:00:00+05:30"), /6 Dec 2026/);
});

test("closed attendance preserves independent verification outcomes and ChiefVoice branding",()=>{
  assert.equal(closedAttendanceStageStatus("unresolved",3,"care_manager_retry_limit_reached"),"unreachable");
  assert.equal(closedAttendanceStageStatus("review",1,"sarvam_result_stage_mismatch"),"needs review");
  assert.equal(closedAttendanceStageStatus("scheduled",0),"call skipped");
  assert.equal(chiefVoiceDisplayText("sarvam_result_stage_mismatch"),"ChiefVoice attendance stage mismatch");
  assert.equal(chiefVoiceDisplayText("sarvam_call_failed"),"ChiefVoice call failed");
});

test("closed missing stage is not misclassified as a skipped call",()=>assert.equal(closedAttendanceStageStatus("not_assigned",0),"time not assigned"));
